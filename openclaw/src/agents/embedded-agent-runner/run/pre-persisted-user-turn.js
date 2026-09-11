export function sessionMessagesContainIdempotencyKey(messages, idempotencyKey) {
    return messages.some((message) => typeof message.idempotencyKey === "string" &&
        message.idempotencyKey === idempotencyKey);
}
export function reconcilePrePersistedCurrentUserTurn(params) {
    const idempotencyKey = params.currentUserTurnMessage
        ?.idempotencyKey;
    if (typeof idempotencyKey !== "string" || idempotencyKey.length === 0) {
        return false;
    }
    const durableIdempotencyKey = params.durableUserTurnMessage?.idempotencyKey;
    // Recorder state is process-local; after restart the durable keyed leaf is the
    // authoritative proof that this exact admitted turn was already persisted.
    const durableTurnMatches = durableIdempotencyKey === idempotencyKey;
    if (!params.userTurnAlreadyPersisted && !durableTurnMatches) {
        return false;
    }
    const messages = params.activeSession.agent.state.messages;
    const tail = messages.at(-1);
    const activeTailMatches = tail?.role === "user" && tail.idempotencyKey === idempotencyKey;
    if (!activeTailMatches && !durableTurnMatches) {
        return false;
    }
    if (activeTailMatches) {
        // Persistence is recorder-owned; either synchronized representation can
        // prove identity. Remove the active copy when present so the model sees it once.
        params.activeSession.agent.state.messages = messages.slice(0, -1);
    }
    return true;
}
