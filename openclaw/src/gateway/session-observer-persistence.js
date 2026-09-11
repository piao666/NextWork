const PERSIST_INTERVAL_MS = 60000;
export function createSessionObserverDigestPersister(params) {
    const preamblePersistedAt = new WeakMap();
    return async (state, digest, final, kind = "model") => {
        const lastPersistedAt = kind === "preamble" ? preamblePersistedAt.get(state) : state.lastPersistedAt;
        const due = lastPersistedAt === undefined || params.now() - lastPersistedAt >= PERSIST_INTERVAL_MS;
        if (!final && !due) {
            return;
        }
        // Live broadcasts are immediate; terminal persistence gets one bounded retry.
        const attempts = final ? 2 : 1;
        for (let attempt = 0; attempt < attempts; attempt += 1) {
            try {
                const accepted = await params.persistDigest({
                    sessionKey: state.sessionKey,
                    sessionId: state.sessionId,
                    agentId: state.agentId,
                    digest,
                    stillCurrent: params.stillCurrent(state.runId, state.sessionKey, state.agentId),
                });
                if (accepted === null) {
                    params.onMissingEntry(state);
                    return;
                }
                if (accepted) {
                    if (kind === "preamble") {
                        preamblePersistedAt.set(state, params.now());
                    }
                    else {
                        state.lastPersistedAt = params.now();
                    }
                }
                return;
            }
            catch (error) {
                if (attempt + 1 === attempts) {
                    params.onError(state, error);
                }
            }
        }
    };
}
