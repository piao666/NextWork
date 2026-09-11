import { getReplyPayloadMetadata, setReplyPayloadMetadata, } from "../../auto-reply/reply-payload.js";
import { PlatformMessageNotDispatchedError } from "../../infra/outbound/deliver-types.js";
import { settlePendingFinalDelivery } from "../../infra/outbound/delivery-completion.js";
export const NO_PENDING_FINAL_CUSTODY = {
    onPlatformSendDispatch: () => Promise.resolve(),
};
export function resolvePendingFinalCompletion(payload) {
    const identity = getReplyPayloadMetadata(payload)?.pendingFinalDeliveryCompletion;
    return identity ? { kind: "pending-final", ...identity } : undefined;
}
export function createDirectPendingFinalCustody(payload) {
    const completion = resolvePendingFinalCompletion(payload);
    if (!completion) {
        return undefined;
    }
    const { kind: _kind, ...identity } = completion;
    let firstDispatch = true;
    let admissionTail = Promise.resolve();
    return {
        bindPendingFinalDelivery: (nextPayload) => setReplyPayloadMetadata(nextPayload, {
            pendingFinalDeliveryCompletion: identity,
        }),
        onPlatformSendDispatch: () => {
            const expectedStates = firstDispatch
                ? ["prepared", "queued"]
                : ["unknown"];
            firstDispatch = false;
            const admission = admissionTail.then(async () => {
                const result = await settlePendingFinalDelivery(completion, "unknown", expectedStates);
                if (result.state !== "unknown") {
                    throw new PlatformMessageNotDispatchedError("Pending final delivery ownership changed before platform dispatch", { cause: new Error(`pending final delivery is ${result.state}`) });
                }
            });
            // Every physical post must observe the state left by the prior post's check.
            admissionTail = admission.catch(() => undefined);
            return admission;
        },
    };
}
export function toCoreManagedDeliveryInfo(info) {
    return {
        kind: info.kind,
        ...(info.assistantMessageIndex === undefined
            ? {}
            : { assistantMessageIndex: info.assistantMessageIndex }),
    };
}
