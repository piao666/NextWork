// Gateway Talk realtime agent-consult bridge.
// Starts chat.send runs that answer realtime Talk tool calls.
import { randomUUID } from "node:crypto";
import { ErrorCodes, errorShape, } from "../../packages/gateway-protocol/src/index.js";
import { normalizeTalkSection } from "../config/talk.js";
import { buildRealtimeVoiceAgentConsultChatMessage } from "../talk/agent-consult-tool.js";
import { abortChatRunById } from "./chat-abort.js";
import { handleChatSend, handleChatSendWithRuntimeTools, } from "./server-methods/chat-send-handler.js";
import { resolveTalkAgentConsultAuthority } from "./talk-client-gateway-control.js";
import { registerTalkRealtimeRelayAgentRun } from "./talk-realtime-relay.js";
import { formatForLog } from "./ws-log.js";
function normalizeTalkChatSendAckStatus(result) {
    if (!result || typeof result !== "object" || Array.isArray(result)) {
        return "started";
    }
    const status = result.status;
    return status === "in_flight" || status === "ok" || status === "timeout" || status === "error"
        ? status
        : "started";
}
function terminalTalkChatSendAckError(status) {
    if (status === "timeout") {
        return errorShape(ErrorCodes.UNAVAILABLE, "Realtime agent consult ended before the run started.");
    }
    if (status === "error") {
        return errorShape(ErrorCodes.UNAVAILABLE, "Realtime agent consult failed before the run started.");
    }
    if (status === "ok") {
        return errorShape(ErrorCodes.UNAVAILABLE, "Realtime agent consult completed before the tool result subscription started.");
    }
    return undefined;
}
/**
 * Starts the agent-consult chat run that backs realtime Talk tool calls.
 */
export async function startTalkRealtimeAgentConsult(params) {
    let message;
    try {
        message = buildRealtimeVoiceAgentConsultChatMessage(params.args);
    }
    catch (err) {
        return { ok: false, error: errorShape(ErrorCodes.INVALID_REQUEST, formatForLog(err)) };
    }
    const idempotencyKey = `talk-${params.callId}-${randomUUID()}`;
    const normalizedTalk = normalizeTalkSection(params.context.getRuntimeConfig().talk);
    const authority = resolveTalkAgentConsultAuthority(params.client?.connect?.scopes);
    let acknowledgedRunId;
    const chatResponse = await new Promise((resolve) => {
        let acknowledged = false;
        const chatSendOptions = {
            req: {
                type: "req",
                id: `${params.requestId}:talk-tool-call`,
                method: "chat.send",
            },
            client: params.client,
            isWebchatConnect: params.isWebchatConnect,
            context: params.context,
            params: {
                sessionKey: params.sessionKey,
                message,
                idempotencyKey,
                ...(normalizedTalk?.consultThinkingLevel
                    ? { thinking: normalizedTalk.consultThinkingLevel }
                    : {}),
                ...(typeof normalizedTalk?.consultFastMode === "boolean"
                    ? { fastMode: normalizedTalk.consultFastMode }
                    : {}),
            },
            respond: (ok, result, error) => {
                acknowledged = true;
                if (ok && !terminalTalkChatSendAckError(normalizeTalkChatSendAckStatus(result))) {
                    const candidateRunId = result && typeof result === "object" && !Array.isArray(result)
                        ? result.runId
                        : undefined;
                    const runId = typeof candidateRunId === "string" ? candidateRunId : idempotencyKey;
                    try {
                        if (params.relaySessionId && params.connId) {
                            registerTalkRealtimeRelayAgentRun({
                                relaySessionId: params.relaySessionId,
                                connId: params.connId,
                                sessionKey: params.sessionKey,
                                runId,
                                callId: params.callId,
                            });
                        }
                        params.onRunStarted?.(runId);
                        acknowledgedRunId = runId;
                    }
                    catch (registrationError) {
                        abortChatRunById(params.context, {
                            runId,
                            sessionKey: params.sessionKey,
                            stopReason: "voice session binding failed",
                        });
                        resolve({
                            ok: false,
                            error: errorShape(ErrorCodes.UNAVAILABLE, formatForLog(registrationError)),
                        });
                        return;
                    }
                }
                resolve(ok
                    ? { ok: true, result }
                    : {
                        ok: false,
                        error: error ?? errorShape(ErrorCodes.UNAVAILABLE, "chat.send failed without error"),
                    });
            },
        };
        // talk.client.toolCall enters below the normal chat.send scope gate, so its
        // delegated run must carry the Talk caller's already-resolved tool boundary.
        const chatSendResult = authority.toolsAllow !== undefined
            ? handleChatSendWithRuntimeTools(chatSendOptions, authority.toolsAllow)
            : handleChatSend(chatSendOptions);
        void Promise.resolve(chatSendResult).then(() => {
            if (!acknowledged) {
                resolve(undefined);
            }
        }, (error) => {
            if (acknowledged) {
                params.context.logGateway.warn(`realtime Talk agent consult failed after acknowledgement: ${formatForLog(error)}`);
                return;
            }
            resolve({
                ok: false,
                error: errorShape(ErrorCodes.UNAVAILABLE, formatForLog(error)),
            });
        });
    });
    if (!chatResponse) {
        return {
            ok: false,
            error: errorShape(ErrorCodes.UNAVAILABLE, "chat.send did not return a realtime tool result"),
        };
    }
    if (!chatResponse.ok) {
        return { ok: false, error: chatResponse.error };
    }
    const result = chatResponse.result;
    const terminalAckError = terminalTalkChatSendAckError(normalizeTalkChatSendAckStatus(result));
    if (terminalAckError) {
        return { ok: false, error: terminalAckError };
    }
    if (!acknowledgedRunId) {
        return {
            ok: false,
            error: errorShape(ErrorCodes.UNAVAILABLE, "chat.send did not acknowledge an active run"),
        };
    }
    return { ok: true, runId: acknowledgedRunId, idempotencyKey };
}
