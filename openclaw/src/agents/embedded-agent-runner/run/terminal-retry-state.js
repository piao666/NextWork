export const MAX_BEFORE_AGENT_FINALIZE_REVISIONS = 3;
export function createEmbeddedRunTerminalRetryState() {
    return {
        reasoningOnlyAttempts: 0,
        emptyResponseAttempts: 0,
        missingAssistantAttempts: 0,
        compactionContinuationAttempts: 0,
        compactionContinuationInstruction: null,
        beforeFinalizeRevisionAttempts: 0,
        codeModeRecovery: { kind: "idle" },
    };
}
