import { runOutboundDelivery, runOutboundDeliveryInternal } from "./deliver-queue.js";
export { resolveOutboundDurableFinalDeliverySupport } from "./deliver-channel.js";
/**
 * @deprecated Direct outbound delivery is compatibility/runtime substrate.
 * New message lifecycle code should use `sendDurableMessageBatch` or
 * `deliverInboundReplyWithMessageSendContext`.
 */
export async function deliverOutboundPayloads(params) {
    return await runOutboundDelivery(params);
}
export async function deliverOutboundPayloadsInternal(params) {
    return await runOutboundDeliveryInternal(params);
}
