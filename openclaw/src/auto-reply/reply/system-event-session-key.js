const REPLY_SYSTEM_EVENT_SESSION_KEY = Symbol("openclaw.reply.systemEventSessionKey");
/** Attach route-owned system-event state without widening public reply option contracts. */
export function withReplySystemEventSessionKey(options, sessionKey) {
    return {
        ...options,
        [REPLY_SYSTEM_EVENT_SESSION_KEY]: sessionKey,
    };
}
/** Read route-owned system-event state after it crosses internal reply-option spreads. */
export function getReplySystemEventSessionKey(options) {
    if (!options) {
        return undefined;
    }
    const value = options[REPLY_SYSTEM_EVENT_SESSION_KEY];
    return typeof value === "string" ? value : undefined;
}
