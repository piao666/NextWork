export function createEmbeddedRunContextRecoveryState() {
    const state = {
        autoCompactionCount: 0,
        lastCompactionTokensAfter: undefined,
        // SAFETY: The snapshot starts absent; typed accounting events supply its later values.
        currentContextSnapshot: undefined,
        lastContextBudgetStatus: undefined,
        overflowCompactionAttempts: 0,
        timeoutCompactionAttempts: 0,
        toolResultTruncationAttempted: false,
        transportDropContinuations: 0,
        observeContextAccounting(event) {
            // Producer order, not terminal usage copies, determines the current context.
            const tokens = event.kind === "compaction" ? event.tokensAfter : event.contextTokens;
            state.currentContextSnapshot = { tokens };
            if (event.kind === "compaction") {
                state.autoCompactionCount += 1;
                state.lastCompactionTokensAfter = tokens;
            }
        },
    };
    return state;
}
