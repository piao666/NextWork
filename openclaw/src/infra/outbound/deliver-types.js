/** Count platform sends without double-counting equivalent receipt representations. */
export function countPhysicalOutboundSends(results) {
    return results.reduce((count, result) => {
        if (result.outcome === "not_sent") {
            return count;
        }
        const receipt = result.receipt;
        if (!receipt) {
            return count + 1;
        }
        // Parts and platform ids describe the same sends. Prefer parts so aggregate
        // receipts preserve multiplicity without counting both representations.
        const receiptCount = receipt.parts.length > 0 ? receipt.parts.length : receipt.platformMessageIds.length;
        return count + Math.max(1, receiptCount);
    }, 0);
}
const PLATFORM_MESSAGE_NOT_DISPATCHED_ERROR_CODE = "OPENCLAW_PLATFORM_MESSAGE_NOT_DISPATCHED";
/**
 * Provider assertion that no recipient-visible send began. Set retryable=false
 * for permanent payload/policy rejection; never use after an ambiguous send.
 */
export class PlatformMessageNotDispatchedError extends Error {
    code = PLATFORM_MESSAGE_NOT_DISPATCHED_ERROR_CODE;
    retryable;
    constructor(message, options) {
        const retryable = options.retryable !== false;
        super(retryable ? message : message.trim() || "Platform rejected the message before dispatch", {
            cause: options.cause,
        });
        this.name = "PlatformMessageNotDispatchedError";
        this.retryable = retryable;
    }
}
export function isPlatformMessageNotDispatchedError(error) {
    return error instanceof PlatformMessageNotDispatchedError;
}
export function isPlatformMessageRejectedError(error) {
    return error instanceof PlatformMessageNotDispatchedError && !error.retryable;
}
/** Every reported payload intentionally omitted delivery; missing evidence stays unknown. */
export function areOutboundPayloadsIntentionallySuppressed(outcomes) {
    return (outcomes.length > 0 &&
        outcomes.every((outcome) => outcome.status === "suppressed" && outcome.reason !== "adapter_returned_no_identity"));
}
/** Error carrying partial delivery results when an outbound send fails mid-batch. */
export class OutboundDeliveryError extends Error {
    results;
    payloadOutcomes;
    sentBeforeError;
    stage;
    recoveryOwnedRetry;
    constructor(message, options) {
        super(message, { cause: options.cause });
        this.name = "OutboundDeliveryError";
        this.results = [...(options.results ?? [])];
        this.payloadOutcomes = [...(options.payloadOutcomes ?? [])];
        this.sentBeforeError =
            this.results.length > 0 ||
                this.payloadOutcomes.some((outcome) => outcome.status === "failed"
                    ? outcome.sentBeforeError
                    : outcome.status === "suppressed" && outcome.reason === "adapter_returned_no_identity");
        this.stage = options.stage ?? "unknown";
    }
}
/** Narrows unknown failures to outbound delivery errors with partial-send metadata. */
export function isOutboundDeliveryError(error) {
    return error instanceof OutboundDeliveryError;
}
