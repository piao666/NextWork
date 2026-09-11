export function createTalkRealtimeRelayIssue(params) {
    return {
        code: "realtime_unavailable",
        message: params.message,
        provider: params.provider,
        ...(params.model ? { model: params.model } : {}),
        transport: "gateway-relay",
        phase: params.phase,
    };
}
export function buildTalkRealtimeRelayIssuePayload(relaySessionId, issue) {
    return {
        relaySessionId,
        type: "error",
        message: issue.message,
        code: issue.code,
        provider: issue.provider,
        ...(issue.model ? { model: issue.model } : {}),
        transport: issue.transport,
        phase: issue.phase,
    };
}
