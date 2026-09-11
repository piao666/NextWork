import { isOperatorUiClient } from "../../utils/message-channel.js";
export function roundedChatSendTimingMs(value) {
    return Math.max(0, Math.round(value * 1000) / 1000);
}
export function chatSendAckServerTimingAttributes(timing) {
    if (!timing) {
        return {};
    }
    return {
        serverReceivedToAckMs: timing.receivedToAckMs,
        serverLoadSessionMs: timing.loadSessionMs,
        ...(timing.prepareAttachmentsMs !== undefined
            ? { serverPrepareAttachmentsMs: timing.prepareAttachmentsMs }
            : {}),
    };
}
export function shouldIncludeChatSendAckServerTiming(client) {
    return isOperatorUiClient(client);
}
const CONTROL_UI_RECONNECT_RESUME_PARAM = "__controlUiReconnectResume";
export function resolveControlUiReconnectResumeParams(params, clientInfo) {
    if (!params || typeof params !== "object" || Array.isArray(params)) {
        return { params, resumeRequested: false };
    }
    const record = params;
    const resumeRequested = record[CONTROL_UI_RECONNECT_RESUME_PARAM] === true && isOperatorUiClient(clientInfo);
    if (!resumeRequested) {
        return { params, resumeRequested: false };
    }
    const validatedParams = { ...record };
    delete validatedParams[CONTROL_UI_RECONNECT_RESUME_PARAM];
    return { params: validatedParams, resumeRequested: true };
}
export function emitOperatorChatSendServerTiming(params) {
    const connId = typeof params.client?.connId === "string" && params.client.connId.trim()
        ? params.client.connId.trim()
        : undefined;
    if (!connId || !isOperatorUiClient(params.client?.connect?.client)) {
        return;
    }
    const nowMs = performance.now();
    params.context.broadcastToConnIds("chat.send_timing", {
        phase: params.phase,
        runId: params.runId,
        sessionKey: params.sessionKey,
        ...(params.agentId ? { agentId: params.agentId } : {}),
        ackToPhaseMs: roundedChatSendTimingMs(nowMs - params.ackedAtMs),
        receivedToPhaseMs: roundedChatSendTimingMs(nowMs - params.receivedAtMs),
        ...(params.dispatchStartedAtMs !== undefined
            ? {
                dispatchStartedToPhaseMs: roundedChatSendTimingMs(nowMs - params.dispatchStartedAtMs),
            }
            : {}),
        ...params.extra,
    }, new Set([connId]), { dropIfSlow: true });
}
