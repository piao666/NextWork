// Persists queue state around the irreversible platform-send boundary.
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { formatErrorMessage } from "../errors.js";
import { OutboundDeliveryError } from "./deliver-types.js";
import { ackDelivery, failDeliveryAfterPlatformSend, markDeliveryPlatformOutcomeUnknown, markDeliveryPlatformSendAttemptStarted, } from "./delivery-queue-storage.js";
const log = createSubsystemLogger("outbound/deliver");
const isAbortError = (err) => err instanceof Error && err.name === "AbortError";
export const isDeliveryAbortError = (err) => isAbortError(err) ||
    (err instanceof OutboundDeliveryError &&
        isAbortError(err.cause));
/** Keeps live and recovered queue transitions on the same producer claim. */
export function createQueuedDeliveryOwner(params) {
    const resolveExpectedPlatformSendAttemptId = () => typeof params.expectedPlatformSendAttemptId === "function"
        ? params.expectedPlatformSendAttemptId()
        : params.expectedPlatformSendAttemptId;
    return {
        ack(options) {
            const expectedPlatformSendAttemptId = resolveExpectedPlatformSendAttemptId();
            if (expectedPlatformSendAttemptId !== undefined) {
                return ackDelivery(params.queueId, params.stateDir, {
                    ...options,
                    expectedPlatformSendAttemptId,
                });
            }
            return options
                ? ackDelivery(params.queueId, params.stateDir, options)
                : params.stateDir !== undefined
                    ? ackDelivery(params.queueId, params.stateDir)
                    : ackDelivery(params.queueId);
        },
        fail(record, error) {
            const expectedPlatformSendAttemptId = resolveExpectedPlatformSendAttemptId();
            if (expectedPlatformSendAttemptId !== undefined) {
                return record(params.queueId, error, params.stateDir, expectedPlatformSendAttemptId);
            }
            return params.stateDir !== undefined
                ? record(params.queueId, error, params.stateDir)
                : record(params.queueId, error);
        },
    };
}
export async function persistQueuedPreSendState(params) {
    try {
        const route = { replyToId: params.route.replyToId ?? null };
        if (params.producerClaimId) {
            await markDeliveryPlatformSendAttemptStarted(params.queueId, params.stateDir, route, params.producerClaimId);
        }
        else {
            await markDeliveryPlatformSendAttemptStarted(params.queueId, params.stateDir, route);
        }
        return "marked";
    }
    catch (markErr) {
        if (params.queuePolicy === "required") {
            throw markErr;
        }
        log.warn(`failed to mark queued delivery ${params.queueId} as platform-send-attempt-started; removing replay intent before best-effort send: ${formatErrorMessage(markErr)}`);
        // Remove only the exact owner before crossing the platform boundary. A lost
        // claim or failed ack aborts the send instead of erasing a replacement owner.
        const options = {
            ...(params.retainSpoolArtifacts ? { retainSpoolArtifacts: true } : {}),
            ...(params.producerClaimId ? { expectedPlatformSendAttemptId: params.producerClaimId } : {}),
        };
        await ackDelivery(params.queueId, params.stateDir, Object.keys(options).length > 0 ? options : undefined);
        return "acked";
    }
}
export async function persistQueuedPostSendState(params) {
    const expectedPlatformSendAttemptId = params.producerClaimId ?? params.expectedPlatformSendAttemptId;
    const owner = createQueuedDeliveryOwner({
        queueId: params.queueId,
        stateDir: params.stateDir,
        expectedPlatformSendAttemptId,
    });
    try {
        if (expectedPlatformSendAttemptId !== undefined) {
            await markDeliveryPlatformOutcomeUnknown(params.queueId, params.stateDir, expectedPlatformSendAttemptId);
        }
        else if (params.stateDir !== undefined) {
            await markDeliveryPlatformOutcomeUnknown(params.queueId, params.stateDir);
        }
        else {
            await markDeliveryPlatformOutcomeUnknown(params.queueId);
        }
        return "marked";
    }
    catch (markErr) {
        if (params.producerClaimId) {
            // A bounded batch may still contain identityless later payloads. Its
            // intermediate state must never become a premature success receipt.
            await failDeliveryAfterPlatformSend(params.queueId, `post-send state persistence failed: ${formatErrorMessage(markErr)}`, params.stateDir, params.producerClaimId);
            return "failed";
        }
        params.onPostSendMarkerError?.(markErr);
        log.warn(`failed to mark queued delivery ${params.queueId} as platform-outcome-unknown; falling back to direct ack (${params.queuePolicy}): ${formatErrorMessage(markErr)}`);
        try {
            // The platform already returned a result. If state marking is unavailable,
            // deleting the intent is safer than leaving it replayable.
            await owner.ack(params.retainSpoolArtifacts ? { retainSpoolArtifacts: true } : undefined);
            return "acked";
        }
        catch (ackErr) {
            const error = `post-send state persistence failed: marker=${formatErrorMessage(markErr)}; ack=${formatErrorMessage(ackErr)}`;
            // Keep the evidence in the same canonical row if both primary state
            // transitions fail; a generic failure update would make it replayable.
            await owner.fail(failDeliveryAfterPlatformSend, error);
            return "failed";
        }
    }
}
