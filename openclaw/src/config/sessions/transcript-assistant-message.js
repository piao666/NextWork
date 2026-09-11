import { applyAssistantDeliveryDirectives } from "./transcript-assistant-delivery.js";
export function applyBeforeMessageWriteToAssistant(params) {
    const nextMessage = params.beforeMessageWrite
        ? params.beforeMessageWrite({
            message: params.message,
            ...(params.agentId ? { agentId: params.agentId } : {}),
            sessionKey: params.sessionKey,
        })
        : params.message;
    if (nextMessage?.role !== "assistant") {
        return undefined;
    }
    return Object.assign(applyAssistantDeliveryDirectives(nextMessage), params.explicitIdempotencyKey ? { idempotencyKey: params.explicitIdempotencyKey } : {});
}
