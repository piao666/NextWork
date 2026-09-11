// Delivery-result adapters for channel turn receipts.
import { formatErrorMessage } from "../../infra/errors.js";
import { listMessageReceiptPlatformIds, resolveMessageReceiptThreadId, } from "../message/receipt.js";
/** Builds a typed non-visible channel outcome without transport identity. */
export function createSuppressedChannelDeliveryResult(params) {
    return {
        visibleReplySent: false,
        suppression: {
            reason: params.reason,
            ...(params.cancelReason ? { cancelReason: params.cancelReason } : {}),
            ...(params.metadata ? { metadata: params.metadata } : {}),
        },
    };
}
const CHANNEL_PARTIAL_DELIVERY_ERROR_CODE = "CHANNEL_PARTIAL_DELIVERY";
/** Preserves provider-visible delivery facts when a later native operation fails. */
export function createChannelPartialDeliveryError(cause, deliveryResult) {
    return Object.assign(new Error(formatErrorMessage(cause), { cause }), {
        code: "CHANNEL_PARTIAL_DELIVERY",
        deliveryResult,
        sentBeforeError: true,
        visibleReplySent: true,
    });
}
export function isChannelPartialDeliveryError(error) {
    if (!error || typeof error !== "object" || Array.isArray(error)) {
        return false;
    }
    const candidate = error;
    return (candidate.code === CHANNEL_PARTIAL_DELIVERY_ERROR_CODE &&
        Boolean(candidate.deliveryResult &&
            typeof candidate.deliveryResult === "object" &&
            !Array.isArray(candidate.deliveryResult) &&
            candidate.deliveryResult.visibleReplySent === true));
}
/** Converts a normalized message receipt into the delivery result shape used by channel turns. */
export function createChannelDeliveryResultFromReceipt(params) {
    const messageIds = listMessageReceiptPlatformIds(params.receipt);
    const threadId = resolveMessageReceiptThreadId(params.receipt, params.threadId);
    return {
        ...(messageIds.length > 0 ? { messageIds } : {}),
        receipt: params.receipt,
        ...(threadId ? { threadId } : {}),
        ...(params.replyToId ? { replyToId: params.replyToId } : {}),
        ...(params.visibleReplySent === undefined ? {} : { visibleReplySent: params.visibleReplySent }),
        ...(params.content === undefined ? {} : { content: params.content }),
        ...(params.deliveryIntent ? { deliveryIntent: params.deliveryIntent } : {}),
    };
}
