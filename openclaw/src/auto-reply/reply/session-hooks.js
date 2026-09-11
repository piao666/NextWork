function buildSessionHookContext(params) {
    return {
        sessionId: params.sessionId,
        sessionKey: params.sessionKey,
        agentId: params.agentId,
    };
}
/** Builds the payload for plugin session-start hooks. */
export function buildSessionStartHookPayload(params) {
    return {
        event: {
            sessionId: params.sessionId,
            sessionKey: params.sessionKey,
            resumedFrom: params.resumedFrom,
        },
        context: buildSessionHookContext({
            sessionId: params.sessionId,
            sessionKey: params.sessionKey,
            agentId: params.agentId,
        }),
    };
}
/** Builds the payload for plugin session-end hooks. */
export function buildSessionEndHookPayload(params) {
    return {
        event: {
            sessionId: params.sessionId,
            sessionKey: params.sessionKey,
            messageCount: params.messageCount ?? 0,
            durationMs: params.durationMs,
            reason: params.reason,
            sessionFile: params.sessionFile,
            transcriptArchived: params.transcriptArchived,
            nextSessionId: params.nextSessionId,
            nextSessionKey: params.nextSessionKey,
        },
        context: buildSessionHookContext({
            sessionId: params.sessionId,
            sessionKey: params.sessionKey,
            agentId: params.agentId,
        }),
    };
}
