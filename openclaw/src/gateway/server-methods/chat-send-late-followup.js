import { isInternalMessageChannel } from "../../utils/message-channel.js";
/** One Gateway admission owns the outcome of its queued reply, including concurrent duplicates. */
export function createChatSendLateFollowupDisposition(params) {
    let terminal = "pending";
    const recordDrop = (batch, reason, settle = true) => {
        if (settle) {
            terminal = "settled";
        }
        params.logGateway.info("webchat late reply disposition", {
            runId: params.runId,
            followupRunId: batch.runId,
            outcome: "late-and-dropped",
            reason,
        });
    };
    return {
        recordQueued: () => {
            if (terminal === "pending") {
                terminal = isInternalMessageChannel(params.originatingChannel) ? "deliver" : "drop";
            }
        },
        deliver: async (batch) => {
            if (terminal === "delivering") {
                return recordDrop(batch, "delivery-in-flight", false);
            }
            if (terminal !== "deliver") {
                return recordDrop(batch, terminal === "pending"
                    ? "terminal-not-recorded"
                    : terminal === "drop"
                        ? "non-webchat-origin"
                        : "already-settled");
            }
            if (!isInternalMessageChannel(batch.originatingChannel)) {
                return recordDrop(batch, "origin-mismatch");
            }
            terminal = "delivering";
            try {
                const result = await params.deliver({ runId: batch.runId, payloads: batch.payloads });
                if (result.kind === "dropped") {
                    return recordDrop(batch, result.reason);
                }
                terminal = "settled";
            }
            catch (error) {
                recordDrop(batch, "delivery-failed");
                throw error;
            }
        },
    };
}
