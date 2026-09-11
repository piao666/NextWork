export function buildWaitResponse(id, decision, snapshot, terminalReason) {
    return {
        id,
        decision,
        createdAtMs: snapshot.createdAtMs,
        expiresAtMs: snapshot.expiresAtMs,
        terminalReason: terminalReason ?? snapshot.terminalReason,
    };
}
