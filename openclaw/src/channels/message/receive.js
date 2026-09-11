/**
 * Channel message receive acknowledgement context.
 *
 * Models ack/nack policy and idempotent receive state transitions for inbound events.
 */
import { formatErrorMessage } from "../../infra/errors.js";
const neverAbortedSignal = new AbortController().signal;
/** Returns whether an ack policy should acknowledge at the supplied processing stage. */
function shouldAckMessageAfterStage(policy, stage) {
    switch (policy) {
        case "after_receive_record":
            return stage === "receive_record";
        case "after_agent_dispatch":
            return stage === "agent_dispatch";
        case "after_durable_send":
            return stage === "durable_send";
        case "manual":
            return false;
    }
    return false;
}
/** Creates a receive context with idempotent ack and explicit nack state transitions. */
export function createMessageReceiveContext(params) {
    let nackInFlight;
    const ctx = {
        id: params.id,
        channel: params.channel,
        ...(params.accountId ? { accountId: params.accountId } : {}),
        message: params.message,
        ackPolicy: params.ackPolicy ?? "after_receive_record",
        ackState: "pending",
        receivedAt: params.receivedAt ?? Date.now(),
        signal: params.signal ?? neverAbortedSignal,
        shouldAckAfter: (stage) => shouldAckMessageAfterStage(ctx.ackPolicy, stage),
        ack: async () => {
            // Ack callbacks must be idempotent because receive pipelines may revisit completed stages.
            if (ctx.ackState === "acked") {
                return;
            }
            await params.onAck?.();
            ctx.ackState = "acked";
            ctx.ackedAt = Date.now();
            delete ctx.nackErrorMessage;
        },
        nack: async (error) => {
            // Share overlapping callbacks; clear rejected work so a later call can retry.
            if (ctx.ackState === "nacked") {
                return;
            }
            if (nackInFlight) {
                await nackInFlight;
                return;
            }
            nackInFlight = (async () => {
                await params.onNack?.(error);
                ctx.ackState = "nacked";
                ctx.nackErrorMessage = formatErrorMessage(error);
            })();
            try {
                await nackInFlight;
            }
            finally {
                nackInFlight = undefined;
            }
        },
    };
    return ctx;
}
