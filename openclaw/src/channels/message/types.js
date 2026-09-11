/** Capability names a channel must advertise before core can rely on durable final delivery. */
export const durableFinalDeliveryCapabilities = [
    "text",
    "media",
    "poll",
    "payload",
    "silent",
    "replyTo",
    "thread",
    "nativeQuote",
    "messageSendingHooks",
    "batch",
    "reconcileUnknownSend",
    "afterSendSuccess",
    "afterCommit",
];
/** Concrete send shapes an adapter can reconcile after an unknown platform outcome. */
export const unknownSendReconciliationKinds = [
    "text",
    "media",
    "payload",
    "poll",
    "batch",
];
/** Canonical ordered list of live-message feature keys. */
export const channelMessageLiveCapabilities = [
    "draftPreview",
    "previewFinalization",
    "progressUpdates",
    "nativeStreaming",
    "quietFinalization",
];
/** Capability keys for turning a preview into a final platform message. */
export const livePreviewFinalizerCapabilities = [
    "finalEdit",
    "normalFallback",
    "discardPending",
    "previewReceipt",
    "retainOnAmbiguousFailure",
];
/** Canonical ordered list of receive acknowledgement policies. */
export const channelMessageReceiveAckPolicies = [
    "after_receive_record",
    "after_agent_dispatch",
    "after_durable_send",
    "manual",
];
