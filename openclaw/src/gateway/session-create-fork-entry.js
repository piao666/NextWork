import { buildMainSessionRecoveryClearPatch } from "../agents/main-session-recovery/main-session-recovery-clear.js";
export function buildForkedGatewaySessionEntry(entry, fork, forkSource, previousEntry) {
    // Replacing the transcript identity also replaces the recovery episode owned by the old row.
    return {
        ...entry,
        ...buildMainSessionRecoveryClearPatch(entry),
        sessionId: fork.sessionId,
        lifecycleRunId: undefined,
        lastRunId: undefined,
        forkSource: previousEntry?.forkSource ?? forkSource,
        ...(previousEntry?.sessionId && previousEntry.sessionId !== fork.sessionId
            ? { previousSessionId: previousEntry.sessionId }
            : {}),
        totalTokens: undefined,
        totalTokensFresh: false,
        totalTokensVersion: undefined,
    };
}
