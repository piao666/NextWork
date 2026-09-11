import { claimDeliveryQueueEntryPlatformSend, dispatchDeliveryQueueEntryPlatformSend, renewDeliveryQueueEntryPlatformSendLease, } from "../delivery-queue-sqlite-claim.js";
import { OUTBOUND_DELIVERY_QUEUE_NAME } from "./delivery-queue-media-staging.js";
/** Atomically transfer a stable pending producer intent to one platform sender. */
export async function claimDeliveryPlatformSendAttempt(id, stateDir, reconciledPlatformSendStartedAt, reconciledPlatformSendAttemptId) {
    return claimDeliveryQueueEntryPlatformSend({
        queueName: OUTBOUND_DELIVERY_QUEUE_NAME,
        id,
        stateDir,
        ...(reconciledPlatformSendStartedAt !== undefined ? { reconciledPlatformSendStartedAt } : {}),
        ...(reconciledPlatformSendAttemptId !== undefined ? { reconciledPlatformSendAttemptId } : {}),
    });
}
/** Claim and atomically upgrade a live reusable producer to renewable ownership. */
export async function claimReusableDeliveryPlatformSendAttempt(id, stateDir) {
    return claimDeliveryQueueEntryPlatformSend({
        queueName: OUTBOUND_DELIVERY_QUEUE_NAME,
        id,
        stateDir,
        requiresProducerClaim: true,
    });
}
/** Extend the exact active producer lease without changing ownership. */
export async function renewDeliveryPlatformSendLease(id, stateDir, claimId) {
    return renewDeliveryQueueEntryPlatformSendLease({
        queueName: OUTBOUND_DELIVERY_QUEUE_NAME,
        id,
        stateDir,
        claimId,
    });
}
/** Promote or refresh the exact live owner at recipient-visible dispatch. */
export function markOwnedDeliveryPlatformSendDispatched(id, stateDir, route, claimId) {
    const dispatched = dispatchDeliveryQueueEntryPlatformSend({
        queueName: OUTBOUND_DELIVERY_QUEUE_NAME,
        id,
        stateDir,
        route,
        claimId,
    });
    if (!dispatched) {
        throw new Error(`Delivery platform claim was lost: ${id}`);
    }
}
