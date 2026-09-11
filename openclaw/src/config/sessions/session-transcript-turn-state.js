import { mergeRestartRecoveryTerminalRunIds, sameRestartRecoveryTerminalRunIds, } from "./restart-recovery-state.js";
export function sessionMatchesExpectedTranscriptTurn(selected, expected) {
    const expectedState = expected.expectedSessionState;
    return Boolean(selected &&
        selected.entry.sessionId === expected.expectedSessionId &&
        (expected.expectedLifecycleRevision === undefined ||
            selected.entry.lifecycleRevision === (expected.expectedLifecycleRevision ?? undefined)) &&
        (expected.expectedWriterRunId === undefined ||
            selected.entry.activeWriterRunId === expected.expectedWriterRunId) &&
        (expectedState === undefined ||
            (selected.entry.abortedLastRun === expectedState.abortedLastRun &&
                selected.entry.mainRestartRecovery?.cycleId === expectedState.mainRestartRecoveryCycleId &&
                selected.entry.mainRestartRecovery?.revision ===
                    expectedState.mainRestartRecoveryRevision &&
                selected.entry.restartRecoveryBeforeAgentReplyState ===
                    expectedState.restartRecoveryBeforeAgentReplyState &&
                selected.entry.restartRecoveryDeliveryReceiptState ===
                    expectedState.restartRecoveryDeliveryReceiptState &&
                selected.entry.restartRecoveryDeliveryToolCallId ===
                    expectedState.restartRecoveryDeliveryToolCallId &&
                selected.entry.restartRecoveryDeliveryRequestFingerprint ===
                    expectedState.restartRecoveryDeliveryRequestFingerprint &&
                selected.entry.restartRecoveryDeliveryRunId ===
                    expectedState.restartRecoveryDeliveryRunId &&
                selected.entry.restartRecoveryDeliverySourceRunId ===
                    expectedState.restartRecoveryDeliverySourceRunId &&
                selected.entry.restartRecoveryRequesterAccountId ===
                    expectedState.restartRecoveryRequesterAccountId &&
                selected.entry.restartRecoveryRequesterSenderId ===
                    expectedState.restartRecoveryRequesterSenderId &&
                selected.entry.restartRecoverySameChannelThreadRequired ===
                    expectedState.restartRecoverySameChannelThreadRequired &&
                selected.entry.restartRecoverySourceIngress ===
                    expectedState.restartRecoverySourceIngress &&
                selected.entry.restartRecoverySourceReplyDeliveryMode ===
                    expectedState.restartRecoverySourceReplyDeliveryMode &&
                sameRestartRecoveryTerminalRunIds(selected.entry.restartRecoveryTerminalRunIds, expectedState.restartRecoveryTerminalRunIds) &&
                selected.entry.status === expectedState.status)));
}
export function buildExpectedTranscriptTurnSessionPatch(params) {
    const appendedCount = params.appendedMessages.filter((message) => message.appended).length;
    const acceptedMessage = appendedCount > 0 ||
        (params.expectedSessionState !== undefined &&
            params.appendedMessages.some((message) => !message.appended));
    const touchUpdatedAt = params.touchSessionEntry === true && appendedCount > 0 ? Date.now() : 0;
    const restartRecoveryTerminalRunIds = params.sessionLifecyclePatch?.restartRecoveryTerminalRunIds
        ? mergeRestartRecoveryTerminalRunIds(params.currentEntry.restartRecoveryTerminalRunIds, params.sessionLifecyclePatch.restartRecoveryTerminalRunIds)
        : undefined;
    return {
        ...(acceptedMessage ? params.sessionLifecyclePatch : undefined),
        ...(acceptedMessage && restartRecoveryTerminalRunIds ? { restartRecoveryTerminalRunIds } : {}),
        ...(touchUpdatedAt > 0
            ? {
                updatedAt: Math.max(params.currentEntry.updatedAt ?? 0, params.sessionLifecyclePatch?.updatedAt ?? 0, touchUpdatedAt),
            }
            : {}),
    };
}
