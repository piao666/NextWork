import { markReplyPayloadForSourceSuppressionDelivery } from "../reply-payload.js";
export function buildSessionsYieldAcknowledgmentPayload(params) {
    const text = params.yieldAcknowledgment?.trim();
    if (!params.yielded ||
        !text ||
        !params.isInteractive ||
        params.isHeartbeat === true ||
        params.silentExpected === true ||
        params.isSubagentSession ||
        params.hasExplicitSilentReply ||
        params.hasVisibleMessageDelivery) {
        return undefined;
    }
    return markReplyPayloadForSourceSuppressionDelivery({ text });
}
